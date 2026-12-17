// Worker WebSocket test scene driven by test/websocket/run-websocket-command.ts against two local wss: servers
// (--websocket-port trusted via TYPESCRIPT_WORKER_TEST_CA_PEM, --untrusted-port untrusted). Run standalone because
// exported/web/device runs have no local TLS test server.
import { GodotObject, Node, OS, print, RefCounted, type SceneTree, Time, TypeScript, Worker } from 'godot';
import { announceExpectedError, check, equal, summary } from '../check.ts';

const WORKER = 'res://src/workers/websocket.worker.ts';
const SECONDS = 120;
// wss-server.ts's REFUSAL_TEXT, REFUSAL_BYTES and FRAGMENTED_BYTES.
const REFUSAL_TEXT = '{"error":"invalid token"}';
const REFUSAL_BYTES = 1000;
const FRAGMENTED_BYTES = 300_000;

type Statistics = { readonly active: number; readonly active_sockets: number; readonly socket_polls: number };
type Reply = { readonly kind: string; readonly value: unknown };

function isReply(data: unknown): data is Reply {
	return typeof data === 'object' && data !== null && 'kind' in data && typeof data.kind === 'string';
}

function statistics(): Statistics {
	const workers = TypeScript.runtime_statistics(false).workers;
	return { active: workers?.active ?? -1, active_sockets: workers?.active_sockets ?? -1, socket_polls: workers?.socket_polls ?? -1 };
}

function argument(name: string): string {
	const prefix = `--${name}=`;
	return OS.get_cmdline_user_args().find((value) => value.startsWith(prefix))?.slice(prefix.length) ?? '';
}

function nextFrame(tree: SceneTree): Promise<void> {
	return new Promise((resolve) => {
		tree.connect('process_frame', () => resolve(), GodotObject.CONNECT_ONE_SHOT);
	});
}

async function within(tree: SceneTree, condition: () => boolean, seconds = SECONDS, each: () => void = () => {}): Promise<boolean> {
	const deadline = Time.get_ticks_msec() + seconds * 1000;
	while (!condition()) {
		if (Time.get_ticks_msec() > deadline) return false;
		each();
		await nextFrame(tree);
	}
	return true;
}

async function milliseconds(tree: SceneTree, count: number): Promise<void> {
	const end = Time.get_ticks_msec() + count;
	await within(tree, () => Time.get_ticks_msec() >= end);
}

// Allocate and collect main-isolate RefCounted wrappers concurrently with worker socket I/O.
function churn(): void {
	for (let made = 0; made < 500; made++) new RefCounted();
	TypeScript.collect_garbage();
}

class Inbox {
	readonly worker = new Worker(WORKER);
	readonly replies: Reply[] = [];
	readonly errors: string[] = [];

	constructor() {
		this.worker.onmessage = (event) => {
			if (isReply(event.data)) this.replies.push(event.data);
		};
		this.worker.addEventListener('error', (event) => {
			event.preventDefault();
			this.errors.push(`${event.message}\n${event.stack}`);
		});
	}

	send(kind: string, url: string, binaryType?: 'blob' | 'arraybuffer', closeAfter?: number): number {
		this.worker.postMessage({ kind, url, binaryType, closeAfter });
		return this.replies.length;
	}

	reply(from: number): unknown {
		return this.replies[from]?.value;
	}

	async ask(tree: SceneTree, kind: string, url: string, binaryType?: 'blob' | 'arraybuffer', closeAfter?: number): Promise<unknown> {
		const from = this.send(kind, url, binaryType, closeAfter);
		await within(tree, () => this.replies.length > from || this.errors.length > 0);
		return this.errors.length > 0 ? this.errors.join(' | ') : this.reply(from);
	}
}

export default class WebSocketSuite extends Node {
	override _ready(): void {
		void this.run();
	}

	async run(): Promise<void> {
		const tree = this.get_tree();
		const port = argument('websocket-port');
		const untrusted = argument('untrusted-port');
		// runGodot (test/websocket/run-websocket.ts) aborts runs that emit no start/result line within 60 s.
		print('[typescript-test] start');
		try {
			check('the runner passed the servers\' ports', port !== '' && untrusted !== '', OS.get_cmdline_user_args().join(' '));
			await webSocketTests(tree, `wss://localhost:${port}`, `wss://localhost:${untrusted}`);
		} catch (error) {
			check('the WebSocket tests ran without an uncaught exception', false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
		}
		const result = summary();
		tree.quit(result.failures.length === 0 ? 0 : 1);
	}
}

async function webSocketTests(tree: SceneTree, server: string, untrustedServer: string): Promise<void> {
	equal('no worker socket is open to begin with', statistics().active_sockets, 0);
	const inbox = new Inbox();
	equal('a worker\'s WebSocket has a browser\'s constants, and refuses what a browser refuses', await inbox.ask(tree, 'api', `${server}/echo`), {
		constants: '0,1,2,3,0,3',
		'a URL that is not ws: or wss:': 'SyntaxError',
		'a URL with a fragment': 'SyntaxError',
		'a protocol that is not a token': 'SyntaxError',
		'a protocol named twice': 'SyntaxError',
		'send while connecting': 'InvalidStateError',
		'close with 1001': 'InvalidAccessError',
		'close with a reason over 123 bytes': 'SyntaxError',
		readyState: 0,
		url: true,
		extensions: '',
		bufferedAmount: 0,
		binaryType: 'blob',
		'binaryType after a value outside it': 'arraybuffer',
		'readyState after close()': 2,
		'close while connecting': [['error', 'close 1006'], false, 3],
	});
	for (const binaryType of ['blob', 'arraybuffer'] as const) {
		const binary = binaryType === 'blob' ? 'Blob' : 'ArrayBuffer';
		equal(`a worker's wss: WebSocket negotiates bearer_, and moves text, 256 KiB and 4 MiB each way, with binaryType ${binaryType}`, await inbox.ask(tree, 'exchange', `${server}/echo`, binaryType), {
			protocol: 'bearer_token123',
			echo: { echo: 'hello', protocol: 'bearer_token123' },
			'256 KiB': `${binary} of 262144 bytes, 0 different`,
			'4 MiB': `${binary} of 4194304 bytes, 0 different`,
			'4 MiB sent': 'received whole',
			'3 bytes sent': { bytes: 3, fnv1a: 200_417_887 },
			close: [1000, 'done', true],
			events: ['open', 'close 1000'],
			states: [0, 1, 2, 3],
		});
	}
	equal('a server\'s close with 3001 is clean, with no error event', await inbox.ask(tree, 'server-close', `${server}/echo`), { close: [3001, 'server done', true], events: ['open', 'close 3001'] });
	equal('a close() the server answers along with TLS close_notify is clean, with the code close() sent', await inbox.ask(tree, 'close-at-once', `${server}/close-at-once`), {
		close: [3002, 'leaving', true],
		events: ['open', 'close 3002'],
	});
	const refusal = ['open', `text ${REFUSAL_TEXT}`, `binary ${REFUSAL_BYTES} true`, "close 4001 'refused' clean"];
	equal('the messages a server sends with its close frame arrive before a clean close', await inbox.ask(tree, 'events', `${server}/message-then-close`), refusal);
	equal('they arrive before a clean close when TLS close_notify follows them in the same read', await inbox.ask(tree, 'events', `${server}/message-then-close-at-once`), refusal);
	equal('a message in three frames with a ping between arrives whole', await inbox.ask(tree, 'events', `${server}/fragmented`, undefined, 1), [
		'open',
		`binary ${FRAGMENTED_BYTES} true`,
		"close 1000 'done' clean",
	]);
	equal('a close frame with no code is a clean 1005', await inbox.ask(tree, 'events', `${server}/close-without-code`), ['open', "close 1005 '' clean"]);
	equal('a connection that ends with no close frame fails: an error, then an unclean 1006', await inbox.ask(tree, 'events', `${server}/drop`), ['open', 'error', "close 1006 '' unclean"]);
	announceExpectedError('a worker\'s WebSocket to a server whose certificate it doesn\'t trust');
	equal('a server whose certificate the worker doesn\'t trust fails the connection: an error event, then an unclean 1006', await inbox.ask(tree, 'untrusted', `${untrustedServer}/echo`), {
		close: [1006, false],
		events: ['error', 'close 1006'],
	});
	await socketPolling(tree, inbox, server);
	inbox.worker.terminate();
	await concurrentWorkers(tree, server);
	await terminatedWorkers(tree, server);
	await closedWorker(tree, server);
}

// A worker polls while a socket is open, and not once after it closes.
async function socketPolling(tree: SceneTree, inbox: Inbox, server: string): Promise<void> {
	equal('a worker opens a socket and keeps it', await inbox.ask(tree, 'open', `${server}/echo`), { opened: true, received: 0 });
	equal('runtime_statistics counts the open socket', statistics().active_sockets, 1);
	const open = statistics().socket_polls;
	await milliseconds(tree, 300);
	const polled = statistics().socket_polls - open;
	check('a worker polls its quiet open socket', polled > 0, `${polled} polls in 300 ms`);
	equal('the worker closes the socket cleanly', await inbox.ask(tree, 'close', `${server}/echo`), { close: [1000, true], events: ['open', 'close 1000'] });
	equal('runtime_statistics counts no open socket once it closed', statistics().active_sockets, 0);
	const closed = statistics().socket_polls;
	await milliseconds(tree, 300);
	equal('a worker whose sockets closed polls no more: it waits for its next message or timer', statistics().socket_polls - closed, 0);
}

// Four workers each move 4 MiB both ways at once, while the main thread makes and collects garbage.
async function concurrentWorkers(tree: SceneTree, server: string): Promise<void> {
	const inboxes = Array.from({ length: 4 }, () => new Inbox());
	const from = inboxes.map((inbox, index) => inbox.send('exchange', `${server}/echo`, index % 2 === 0 ? 'arraybuffer' : 'blob'));
	const done = await within(tree, () => inboxes.every((inbox, index) => inbox.replies.length > (from[index] ?? 0) || inbox.errors.length > 0), SECONDS, churn);
	check('four workers\' sockets finish at once, with the main thread collecting garbage', done);
	inboxes.forEach((inbox, index) => {
		const reply = inbox.reply(from[index] ?? 0);
		const value = typeof reply === 'object' && reply !== null ? reply : {};
		const binary = index % 2 === 0 ? 'ArrayBuffer' : 'Blob';
		equal(`worker ${index} of four moved 4 MiB each way and closed cleanly`, [inbox.errors, '4 MiB' in value && value['4 MiB'], '4 MiB sent' in value && value['4 MiB sent'], 'close' in value && value.close], [
			[],
			`${binary} of 4194304 bytes, 0 different`,
			'received whole',
			[1000, 'done', true],
		]);
		inbox.worker.terminate();
	});
	equal('runtime_statistics counts no open socket after them', statistics().active_sockets, 0);
}

// terminate() frees a worker's sockets mid-handshake and mid-stream.
async function terminatedWorkers(tree: SceneTree, server: string): Promise<void> {
	const connecting = Array.from({ length: 4 }, () => new Inbox());
	const askedConnecting = connecting.map((inbox) => inbox.send('connect', `${server}/slow-handshake`));
	await within(tree, () => connecting.every((inbox, index) => inbox.replies.length > (askedConnecting[index] ?? 0)));
	equal('four workers each have a socket waiting on its handshake', [connecting.map((inbox, index) => inbox.reply(askedConnecting[index] ?? 0)), statistics().active_sockets], [[0, 0, 0, 0], 4]);
	for (const inbox of connecting) inbox.worker.terminate();
	equal('terminate() frees a worker\'s socket mid-handshake', statistics().active_sockets, 0);
	const streaming = Array.from({ length: 4 }, () => new Inbox());
	const askedStreaming = streaming.map((inbox) => inbox.send('stream', `${server}/stream`));
	await within(tree, () => streaming.every((inbox, index) => inbox.replies.length > (askedStreaming[index] ?? 0)), SECONDS, churn);
	equal('four workers each receive 4 MiB messages as fast as the server sends them', streaming.map((inbox, index) => inbox.reply(askedStreaming[index] ?? 0)), Array(4).fill({ opened: true, streaming: true }));
	const before = statistics();
	for (const inbox of streaming) inbox.worker.terminate();
	const after = statistics();
	equal('terminate() frees each worker\'s socket mid-stream', [before.active_sockets, after.active_sockets, after.active - before.active], [4, 0, -4]);
}

// A worker that calls close() with a socket open closes it, and ends.
async function closedWorker(tree: SceneTree, server: string): Promise<void> {
	const inbox = new Inbox();
	const before = statistics().active;
	equal('a worker calls close() with its socket open', await inbox.ask(tree, 'close-worker', `${server}/echo`), 1);
	const ended = await within(tree, () => statistics().active === before - 1);
	check('it ends, closing its socket', ended && statistics().active_sockets === 0, JSON.stringify(statistics()));
}
